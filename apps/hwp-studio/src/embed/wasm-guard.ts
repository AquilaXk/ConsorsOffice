// ConsorsOffice: WASM entry guard. Embed RPC handlers are queued per guard instance so two
// document operations never interleave across awaits, and a WASM trap poisons the wasm-bindgen
// handle into a state where every later call fails with "recursive use of an object detected".
// When that happens the document handle is replaced and the last opened bytes are loaded again,
// while the failing request still rejects and the event is recorded so no test can pass over a
// recovery. The retained copy is capped: larger documents are re-requested on recovery instead
// of keeping a second full copy for the lifetime of the guard.
import type { EmbedRpcHandlers } from './rpc-router.ts';
import type { WasmBridge } from '@/core/wasm-bridge';
import { dropTrappedDocument } from '../core/wasm-bridge-recovery.ts';
import { isWasmPreflightError } from './wasm-preflight.ts';

export interface WasmRecoveryEvent {
  at: string;
  method: string;
  message: string;
  stack: string | null;
  restored: 'bytes' | 'blank' | 'failed';
}

/** Largest opened document whose bytes are retained for trap recovery (8 MiB). */
export const MAX_RETAINED_DOCUMENT_BYTES = 8 * 1024 * 1024;

export interface WasmDocumentBytes {
  bytes: Uint8Array;
  fileName: string;
}

export interface WasmGuardOptions {
  wasm: WasmBridge;
  refreshDocument: () => Promise<void> | void;
  /**
   * Asks the document source for the bytes again when a trap recovery needs a document larger
   * than MAX_RETAINED_DOCUMENT_BYTES. Returning null falls back to a blank document.
   */
  requestDocument?: (fileName: string) =>
    | Promise<Uint8Array | WasmDocumentBytes | null>
    | Uint8Array
    | WasmDocumentBytes
    | null;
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
  if (isWasmPreflightError(error)) return false;
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return TRAP_PATTERNS.some((pattern) => text.includes(pattern));
}

function releaseQuietly(wasm: WasmBridge): void {
  dropTrappedDocument(wasm);
}

function asDocumentBytes(
  value: Uint8Array | WasmDocumentBytes | null | undefined,
  fallbackFileName: string,
): WasmDocumentBytes | null {
  if (value instanceof Uint8Array) return { bytes: value, fileName: fallbackFileName };
  if (value && value.bytes instanceof Uint8Array) {
    return {
      bytes: value.bytes,
      fileName: typeof value.fileName === 'string' && value.fileName ? value.fileName : fallbackFileName,
    };
  }
  return null;
}

export function guardEmbedRpcHandlers(
  handlers: EmbedRpcHandlers,
  options: WasmGuardOptions,
): EmbedRpcHandlers {
  let queueTail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T> | T): Promise<T> => {
    const run = () => Promise.resolve().then(operation);
    const next = queueTail.then(run, run);
    queueTail = next.then(() => undefined, () => undefined);
    return next;
  };
  let lastDocument: { bytes: Uint8Array | null; fileName: string } | null = null;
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
        let document: WasmDocumentBytes | null = null;
        if (lastDocument) {
          if (lastDocument.bytes) {
            document = { bytes: lastDocument.bytes, fileName: lastDocument.fileName };
          } else if (options.requestDocument) {
            try {
              document = asDocumentBytes(await options.requestDocument(lastDocument.fileName), lastDocument.fileName);
            } catch (requestError) {
              console.error('[hwp-wasm-recovery] re-requesting the last document failed', requestError);
            }
          }
        }
        if (document) {
          options.wasm.loadDocument(document.bytes.slice(), document.fileName);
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

  const wrapMethod = <K extends keyof EmbedRpcHandlers>(method: K, fn: EmbedRpcHandlers[K]): EmbedRpcHandlers[K] => {
    const wrapped = (...args: Parameters<EmbedRpcHandlers[K]>): Promise<Awaited<ReturnType<EmbedRpcHandlers[K]>>> => {
      const invoke = async (): Promise<Awaited<ReturnType<EmbedRpcHandlers[K]>>> => {
        try {
          const result = await Reflect.apply(fn, handlers, args) as Awaited<ReturnType<EmbedRpcHandlers[K]>>;
          if (method === 'loadFile' && args[0] instanceof Uint8Array && typeof args[1] === 'string') {
            const keepSnapshot = args[0].byteLength <= MAX_RETAINED_DOCUMENT_BYTES;
            lastDocument = {
              // The transferred input is borrowed above the cap when no re-request source exists:
              // recovery still works without keeping a second full copy of the document.
              bytes: keepSnapshot ? args[0].slice() : options.requestDocument ? null : args[0],
              fileName: args[1],
            };
          } else if (method === 'createBlankDocument') {
            lastDocument = null;
          }
          return result;
        } catch (error) {
          if (isWasmTrap(error)) await recover(String(method), error);
          throw error;
        }
      };
      return QUEUE_BYPASS.has(String(method)) ? invoke() : serialize(invoke);
    };
    return wrapped as EmbedRpcHandlers[K];
  };

  const wrapperCache = new Map<string, { orig: unknown; wrapped: EmbedRpcHandlers[keyof EmbedRpcHandlers] }>();

  return new Proxy(handlers, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || !Object.hasOwn(target, prop) || typeof value !== 'function') {
        return value;
      }
      const cached = wrapperCache.get(prop);
      if (cached && cached.orig === value) return cached.wrapped;
      const wrapped = wrapMethod(prop as keyof EmbedRpcHandlers, value as EmbedRpcHandlers[keyof EmbedRpcHandlers]);
      wrapperCache.set(prop, { orig: value, wrapped });
      return wrapped;
    },
  });
}
