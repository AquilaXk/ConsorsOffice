// ConsorsOffice native HWP session reverse-RPC bridge (PD-1095).
// The sandboxed studio iframe (`Origin: null`) cannot call Tauri IPC or `POST /api/ipc` directly.
// Engine operations travel over the transferred MessagePort as `shell_hwp_rpc` events to
// `hwp-host.js`, which proxies them through `invokeIpc("hwp_session", ...)` and replies via
// the queue-bypass `hwpSessionReply` RPC.

export const SHELL_HWP_RPC_REASON = 'shell_hwp_rpc' as const;
export const HWP_RPC_TIMEOUT_MS = 60_000;
const REPLY_KEYS = ['requestId', 'response', 'bytes', 'error'] as const;

export interface ShellHwpRpcRequest {
  schemaVersion: 1;
  reason: typeof SHELL_HWP_RPC_REASON;
  requestId: number;
  payload: Record<string, unknown>;
  bytes?: Uint8Array;
}

export interface ShellHwpRpcResult {
  response: Record<string, unknown>;
  bytes?: Uint8Array;
}

export type ShellHwpRpcSink = (request: ShellHwpRpcRequest) => void;

export type DirectHwpRpcTransport = (
  payload: Record<string, unknown>,
  bytes?: Uint8Array,
) => Promise<ShellHwpRpcResult>;

interface Waiter {
  resolve: (result: ShellHwpRpcResult) => void;
  reject: (error: Error) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface ShellHwpRpcBridge {
  invoke(payload: Record<string, unknown>, bytes?: Uint8Array): Promise<ShellHwpRpcResult>;
  reply(params: unknown): { accepted: boolean };
  setDirectTransport(transport: DirectHwpRpcTransport | null): void;
  hasTransport(): boolean;
  readonly relay: {
    add(sink: ShellHwpRpcSink): () => void;
  };
}

export function createShellHwpRpcBridge(timeoutMs = HWP_RPC_TIMEOUT_MS): ShellHwpRpcBridge {
  const sinks = new Set<ShellHwpRpcSink>();
  const waiting = new Map<number, Waiter>();
  let directTransport: DirectHwpRpcTransport | null = null;
  let lastId = 0;

  return {
    setDirectTransport(transport) {
      directTransport = transport;
    },
    hasTransport() {
      return directTransport !== null || sinks.size > 0;
    },
    async invoke(payload, bytes) {
      if (directTransport) {
        return directTransport(payload, bytes);
      }
      if (sinks.size === 0) {
        throw new Error('HWP 네이티브 IPC 포트가 연결되어 있지 않습니다.');
      }
      const requestId = ++lastId;
      return new Promise<ShellHwpRpcResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(requestId);
          reject(new Error(`HWP 네이티브 세션 응답 시간 초과 (${String(payload.op ?? 'unknown')})`));
        }, timeoutMs);
        const cleanup = () => {
          clearTimeout(timer);
          waiting.delete(requestId);
        };
        waiting.set(requestId, {
          resolve: (result) => {
            cleanup();
            resolve(result);
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
        });
        const message: ShellHwpRpcRequest = {
          schemaVersion: 1,
          reason: SHELL_HWP_RPC_REASON,
          requestId,
          payload,
          ...(bytes !== undefined ? { bytes } : {}),
        };
        for (const sink of sinks) sink(message);
      });
    },
    reply(params: unknown): { accepted: boolean } {
      if (!isRecord(params)) throw new Error('hwpSessionReply params must be an object');
      const unknown = Object.keys(params).filter((key) => !(REPLY_KEYS as readonly string[]).includes(key));
      if (unknown.length > 0) throw new Error(`hwpSessionReply params contains unknown field: ${unknown[0]}`);
      const requestId = params.requestId;
      if (!Number.isSafeInteger(requestId) || (requestId as number) < 1) {
        throw new Error('hwpSessionReply requestId must be a positive safe integer');
      }
      const waiter = waiting.get(requestId as number);
      if (!waiter) return { accepted: false };
      if (typeof params.error === 'string') {
        waiter.reject(new Error(params.error));
        return { accepted: true };
      }
      if (!isRecord(params.response)) {
        waiter.reject(new Error('HWP 세션 응답이 비어 있습니다.'));
        return { accepted: true };
      }
      let outBytes: Uint8Array | undefined;
      if (params.bytes instanceof ArrayBuffer) {
        outBytes = new Uint8Array(params.bytes);
      } else if (params.bytes instanceof Uint8Array) {
        outBytes = params.bytes;
      }
      waiter.resolve({ response: params.response, ...(outBytes !== undefined ? { bytes: outBytes } : {}) });
      return { accepted: true };
    },
    relay: {
      add(sink: ShellHwpRpcSink): () => void {
        sinks.add(sink);
        return () => {
          sinks.delete(sink);
        };
      },
    },
  };
}
