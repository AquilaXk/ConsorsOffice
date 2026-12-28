// ConsorsOffice: 보안 ▸ 문서 암호 설정 (PD-396, PD-1095).
// Passwords are never returned, stored, logged, or retained in JavaScript memory: every
// set/change/clear/export/verify request routes directly to the native Rust `HwpEditorSession`
// (`ZeroizingSecret`).
import type { CommandDef } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import { sha256Hex } from '../core/sha256.ts';

export const SET_DOCUMENT_PASSWORD_COMMAND_ID = 'file:set-password';
export const CLEAR_DOCUMENT_PASSWORD_COMMAND_ID = 'file:clear-password';
export const CHANGE_DOCUMENT_PASSWORD_COMMAND_ID = 'file:change-password';

/** The official bounds of a new password (help page 문서 암호 변경 및 해제): at least 5 and at most 44 characters. */
export const PASSWORD_MIN_CHARS = 5;
export const PASSWORD_MAX_CHARS = 44;

export type SecurityLevel = 'normal' | 'high';

export type PasswordChange =
  | { readonly kind: 'change'; readonly current: string | null; readonly next: string; readonly confirm: string; readonly securityLevel?: SecurityLevel }
  | { readonly kind: 'clear'; readonly current: string | null };

export interface PasswordChangeOptions {
  readonly askCurrent: boolean;
  readonly securityLevel?: SecurityLevel;
  /** Returns an error message to keep the dialog open, or null when accepted (supports async Rust check). */
  readonly validate: (request: PasswordChange) => string | null | Promise<string | null>;
}

const WRONG_CURRENT_MESSAGE = '현재 암호가 맞지 않습니다.';
const CONTROL_CHARACTER_MESSAGE = '암호에 제어 문자를 포함할 수 없습니다.';
const TOO_SHORT_MESSAGE = `새 암호는 ${PASSWORD_MIN_CHARS}자 이상이어야 합니다.`;
const TOO_LONG_MESSAGE = `새 암호는 ${PASSWORD_MAX_CHARS}자까지입니다.`;
const MISMATCH_MESSAGE = '새 암호와 암호 확인이 같지 않습니다.';
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/** Validates format rules of a password change request (used by unit tests and client pre-validation). */
export function checkPasswordChange(request: PasswordChange, held: string | null): string | null {
  if (held !== null && request.current !== held) return WRONG_CURRENT_MESSAGE;
  if (request.kind === 'clear') return null;
  if (CONTROL_CHARACTERS.test(request.next)) return CONTROL_CHARACTER_MESSAGE;
  if (request.next.length < PASSWORD_MIN_CHARS) return TOO_SHORT_MESSAGE;
  if (request.next.length > PASSWORD_MAX_CHARS) return TOO_LONG_MESSAGE;
  return request.next === request.confirm ? null : MISMATCH_MESSAGE;
}

const NOT_SET_MESSAGE = '문서 암호가 설정되어 있지 않습니다.';
const EXPORT_FAILED_MESSAGE = '암호 문서를 만들지 못했습니다.';
const VERIFY_FAILED_MESSAGE = '암호 문서를 다시 열지 못했습니다.';
const OPENS_WITHOUT_PASSWORD_MESSAGE = '암호 문서가 암호 없이도 열립니다.';

export type ProtectedFormat = 'hwp' | 'hwpx';

type NativePasswordBridge = Pick<
  WasmBridge,
  | 'documentGeneration'
  | 'fileName'
  | 'passwordSet'
  | 'requiresPasswordForSave'
  | 'setSavePassword'
  | 'clearSavePassword'
  | 'exportHwpProtected'
  | 'exportHwpxProtected'
  | 'verifyProtectedBytes'
>;

export interface SavePassword {
  readonly command: CommandDef;
  readonly clearCommand: CommandDef;
  readonly changeCommand: CommandDef;
  isSet(wasm: Pick<NativePasswordBridge, 'passwordSet'>): boolean;
  clear(): void;
  exportBytes(wasm: NativePasswordBridge, format: ProtectedFormat): Promise<Uint8Array>;
  verifyBytes(wasm: NativePasswordBridge, data: Uint8Array): Promise<{ ok: true; pageCount: number; format: string }>;
}

function newVerifierNonce(): string {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('안전한 난수 생성기를 사용할 수 없습니다.');
  }
  const buf = new Uint8Array(16);
  globalThis.crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < buf.length; i += 1) out += buf[i].toString(16).padStart(2, '0');
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function makeVerifier(secret: string, generation: number): { nonce: string; hash: string; generation: number } {
  const nonce = newVerifierNonce();
  return { nonce, hash: sha256Hex(`${nonce}:${secret}`), generation };
}

export function createSavePassword(
  ask: (fileName: string) => Promise<string | null>,
  onSet: () => void = () => {},
  onClear: () => void = () => {},
  hasOpenedProtection: () => boolean = () => false,
  getGeneration?: () => number,
  askChange: (options: PasswordChangeOptions) => Promise<PasswordChange | null> = () => Promise.resolve(null),
): SavePassword {
  let verifier: { nonce: string; hash: string; generation: number } | null = null;

  const activeVerifier = () => {
    if (verifier !== null && getGeneration && verifier.generation !== getGeneration()) {
      verifier = null;
    }
    return verifier;
  };

  const isCurrentlySet = (): boolean => activeVerifier() !== null;
  const securityLevelOf = (wasm: { securityLevel?: SecurityLevel }): SecurityLevel =>
    wasm.securityLevel === 'normal' ? 'normal' : 'high';

  const command: CommandDef = {
    id: SET_DOCUMENT_PASSWORD_COMMAND_ID,
    label: '문서 암호 설정…',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument,
    async execute(services) {
      const generation = services.wasm.documentGeneration;
      let next = await ask(services.wasm.fileName);
      if (next === null || services.wasm.documentGeneration !== generation) {
        next = null;
        return;
      }
      if (next.length === 0 || next.length > PASSWORD_MAX_CHARS || CONTROL_CHARACTERS.test(next)) {
        next = null;
        return;
      }
      let nextVerifier: { nonce: string; hash: string; generation: number } | null = null;
      try {
        await services.wasm.setSavePassword(next);
        nextVerifier = makeVerifier(next, generation);
      } finally {
        next = null;
      }
      verifier = nextVerifier;
      services.documentState.markDirty('document-password');
      onSet();
    },
  };

  const clearCommand: CommandDef = {
    id: CLEAR_DOCUMENT_PASSWORD_COMMAND_ID,
    label: '문서 암호 해제',
    canExecute: (ctx) => ctx.hasDocument && (isCurrentlySet() || hasOpenedProtection()),
    async execute(services) {
      const wasProtected = services.wasm.passwordSet || services.wasm.requiresPasswordForSave || isCurrentlySet();
      await services.wasm.clearSavePassword();
      verifier = null;
      if (wasProtected) {
        services.documentState.markDirty('document-password');
        onClear();
      }
    },
  };

  const changeCommand: CommandDef = {
    id: CHANGE_DOCUMENT_PASSWORD_COMMAND_ID,
    label: '문서 암호 변경 및 해제…',
    opensDialog: true,
    canExecute: clearCommand.canExecute,
    async execute(services) {
      const generation = services.wasm.documentGeneration;
      const currentVerifier = activeVerifier();
      const askCurrent = services.wasm.passwordSet || currentVerifier !== null;
      const securityLevel = securityLevelOf(services.wasm);
      let appliedKind: 'change' | 'clear' | null = null;
      let nextVerifier: { nonce: string; hash: string; generation: number } | null = currentVerifier;

      const validate = (candidate: PasswordChange): string | null | Promise<string | null> => {
        if (askCurrent) {
          if (candidate.current === null) return WRONG_CURRENT_MESSAGE;
          if (currentVerifier !== null && !constantTimeEqual(sha256Hex(`${currentVerifier.nonce}:${candidate.current}`), currentVerifier.hash)) {
            return WRONG_CURRENT_MESSAGE;
          }
        }
        const formatErr = checkPasswordChange(candidate, null);
        if (formatErr !== null) return formatErr;
        if (services.wasm.documentGeneration !== generation) return null;
        return (async () => {
          try {
            if (candidate.kind === 'clear') {
              await services.wasm.clearSavePassword(candidate.current ?? undefined);
              appliedKind = 'clear';
              nextVerifier = null;
            } else {
              await services.wasm.setSavePassword(candidate.next, candidate.current ?? undefined, candidate.securityLevel ?? securityLevel);
              appliedKind = 'change';
              nextVerifier = makeVerifier(candidate.next, generation);
            }
            return null;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/현재 암호|비밀번호가 일치하지 않|WrongPassword/i.test(msg)) {
              return WRONG_CURRENT_MESSAGE;
            }
            return msg || WRONG_CURRENT_MESSAGE;
          }
        })();
      };

      const request = await askChange({ askCurrent, securityLevel, validate });
      if (request === null || services.wasm.documentGeneration !== generation) return;
      if (appliedKind === null) {
        const outcome = await validate(request);
        if (outcome !== null || services.wasm.documentGeneration !== generation) return;
      }
      if (appliedKind === 'clear') {
        verifier = null;
        services.documentState.markDirty('document-password');
        onClear();
        return;
      }
      if (appliedKind === 'change') {
        verifier = nextVerifier;
        services.documentState.markDirty('document-password');
        onSet();
      }
    },
  };

  return {
    command,
    clearCommand,
    changeCommand,
    isSet: (wasm) => {
      if (getGeneration && verifier !== null && verifier.generation !== getGeneration()) {
        verifier = null;
        return false;
      }
      return Boolean(wasm.passwordSet) && (verifier !== null || !getGeneration);
    },
    clear() {
      verifier = null;
    },
    async exportBytes(wasm, format) {
      if (!wasm.passwordSet) throw new Error(NOT_SET_MESSAGE);
      try {
        return format === 'hwpx' ? await wasm.exportHwpxProtected() : await wasm.exportHwpProtected();
      } catch (err) {
        if (err instanceof Error && err.message === NOT_SET_MESSAGE) throw err;
        throw new Error(EXPORT_FAILED_MESSAGE);
      }
    },
    async verifyBytes(wasm, data) {
      if (!wasm.passwordSet) throw new Error(NOT_SET_MESSAGE);
      try {
        return await wasm.verifyProtectedBytes(data);
      } catch (err) {
        if (err instanceof Error && (err.message === NOT_SET_MESSAGE || err.message === OPENS_WITHOUT_PASSWORD_MESSAGE)) {
          throw err;
        }
        throw new Error(VERIFY_FAILED_MESSAGE);
      }
    },
  };
}
