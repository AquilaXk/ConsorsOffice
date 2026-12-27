// ConsorsOffice: 보안 ▸ 배포용 문서 편집 (PD-431). Invokes the engine's `convertToEditable()` on the
// loaded HWP/HWPX document and returns the editor to normal edit mode so view-only/distribution
// documents can be edited intentionally.
import type { CommandDef } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import { tryWasmDoc } from '../core/wasm-boundary.ts';

export const CONVERT_EDITABLE_COMMAND_ID = 'file:convert-editable';

const engineOf = (wasm: WasmBridge) => tryWasmDoc(wasm, ['convertToEditable']);

export const convertEditableCommand: CommandDef = {
  id: CONVERT_EDITABLE_COMMAND_ID,
  label: '배포용 문서 편집',
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    const doc = engineOf(services.wasm);
    if (!doc || typeof doc.convertToEditable !== 'function') return;
    try {
      doc.convertToEditable();
      services.setEditMode('normal');
      services.documentState.markDirty('convert-editable');
      services.refreshDocumentStatus();
    } catch (err) {
      console.warn('[file:convert-editable] 배포용 문서 편집 전환 실패:', err);
    }
  },
};
