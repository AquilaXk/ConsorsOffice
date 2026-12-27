// ConsorsOffice: 쪽 > 구역 나누기 (PD-403). The engine call is the reference editor's WASM `splitSection` (rhwp 0.9, MIT):
// it splits the body at the caret like the official 구역 나누기 (the new section keeps the section and column
// definitions and starts on a new page). The editor has no command for it; this one runs it the way `page:break` runs
// the page break. The official command has no dialog.
import type { CommandDef } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import { parseOkResponse, requireWasmDoc } from '../core/wasm-boundary.ts';

export const SECTION_BREAK_COMMAND_ID = 'page:section-break';

const engineOf = (wasm: WasmBridge) =>
  requireWasmDoc(wasm, ['splitSection'], 'page:section-break');

export const sectionBreakCommand: CommandDef = {
  id: SECTION_BREAK_COMMAND_ID,
  label: '구역 나누기',
  canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.inTable,
  execute(services) {
    const ih = services.getInputHandler();
    if (!ih) return;
    const pos = ih.getPosition();
    try {
      ih.executeOperation({
        kind: 'snapshot',
        operationType: 'splitSection',
        operation: (wasm) => {
          const result = parseOkResponse(
            engineOf(wasm).splitSection(pos.sectionIndex, pos.paragraphIndex, pos.charOffset),
            'splitSection',
          );
          if (result.ok !== true) return pos;
          const section = typeof result.section === 'number' ? result.section : pos.sectionIndex + 1;
          const para = typeof result.para === 'number' ? result.para : 0;
          const charOffset = typeof result.charOffset === 'number' ? result.charOffset : 0;
          return { sectionIndex: section, paragraphIndex: para, charOffset };
        },
        meta: { actionId: SECTION_BREAK_COMMAND_ID, domain: 'page', refresh: 'full', dirtyScope: 'document' },
      });
    } catch (err) {
      console.warn('[page:section-break] 구역 나누기 실패:', err);
    }
  },
};
